import { observer } from 'mobx-react-lite';
import { useStore } from '@/hooks/useStore';
import './blockly-loading.scss';

const BlocklyLoading = observer(() => {
    const { blockly_store } = useStore();
    const { is_loading } = blockly_store;

    return (
        <>
            {is_loading && (
                <div className='bot__loading' data-testid='blockly-loader'>
                    <div className='bot__loading-bars' role='progressbar' aria-label='Loading Blockly'>
                        {[0, 1, 2, 3, 4].map(i => (
                            <span key={i} className='bot__loading-bar' />
                        ))}
                    </div>
                    <div className='bot__loading-text'>Loading Blockly...</div>
                </div>
            )}
        </>
    );
});

export default BlocklyLoading;
